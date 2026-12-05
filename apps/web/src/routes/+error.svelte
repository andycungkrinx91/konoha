<script lang="ts">
  import { page } from '$app/state';
  import { goto, invalidateAll } from '$app/navigation';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { NINJA_ROSTER } from '#lib/shared/ui/ninjaRoster.ts';
  import AnimatedNinjaSprite from '#lib/shared/ui/AnimatedNinjaSprite.svelte';
  import { motionReveal, magneticHover, animeEntrance } from '#lib/shared/motion/index.ts';

  const status = $derived(page.status || 500);
  const errorObj = $derived((page.error || {}) as { message?: string; error_id?: string });
  const errorMessage = $derived(errorObj.message || 'An unexpected error occurred');
  const errorId = $derived(errorObj.error_id || 'err_system');

  const is404 = $derived(status === 404);
  const isRateLimit = $derived(status === 429);
  const isTimeout = $derived(status === 408 || status === 504);
  const isServer = $derived(status >= 500 && status !== 504);

  const errorTitle = $derived(
    is404 ? 'Page Not Found'
      : status === 401 ? 'Authentication Required'
        : status === 403 ? 'Access Forbidden'
          : isRateLimit ? 'Too Many Requests'
            : isTimeout ? 'Gateway Timeout'
              : status === 502 ? 'Bad Gateway'
                : status === 503 ? 'Service Unavailable'
                  : isServer ? 'Internal Server Error'
                    : 'Application Error'
  );

  const errorDescription = $derived(
    is404 ? 'The requested scroll or village route could not be located. All 9 Konoha shinobi have fanned out across the perimeter.'
      : status === 401 ? 'Your ninja session has expired or requires a valid authentication token. Please log in again.'
        : status === 403 ? 'You do not have the required clearance level to access this restricted jutsu or endpoint.'
          : isRateLimit ? 'Rate limit exceeded. The gateway is cooling down; please wait a brief moment before issuing more commands.'
            : isTimeout ? 'The gateway upstream server took too long to respond. The background service might be busy.'
              : status === 502 ? 'The backend bridge or gateway received an invalid upstream response.'
                : status === 503 ? 'The service is temporarily unavailable or undergoing routine maintenance.'
                  : isServer ? 'A server-side shinobi exception occurred while processing this request.'
                    : 'An unexpected condition occurred within the application.'
  );

  let isRetrying = $state(false);
  let activeNinjaId = $state('01_sannin');
  let hoveredNinjaId = $state('');

  const featuredNinja = $derived(
    NINJA_ROSTER.find((n) => n.id === activeNinjaId) || NINJA_ROSTER[0]
  );

  async function handleRetry() {
    isRetrying = true;
    toast.info('Re-synchronizing gateway state...', { duration: 2000 });
    try {
      await invalidateAll();
      toast.success('Synchronized successfully');
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : 'Server unreachable';
      toast.error('Retry failed: ' + msg);
    } finally {
      isRetrying = false;
    }
  }

  function handleGoBack() {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      window.history.back();
    } else {
      goto('/');
    }
  }

  async function copySanitizedDetails() {
    const details = {
      status,
      title: errorTitle,
      path: page.url.pathname,
      timestamp: new Date().toISOString(),
      error_id: errorId
    };

    try {
      await navigator.clipboard.writeText(JSON.stringify(details, null, 2));
      toast.success('Sanitized error details copied to clipboard');
    } catch (_) {
      toast.error('Unable to copy to clipboard');
    }
  }
</script>

<div class="min-h-[72dvh] flex flex-col items-center justify-center p-4 sm:p-6 text-center select-text">
  <div
    use:motionReveal={{ y: 20, duration: 480, immediate: true }}
    data-testid="konoha-error-stage"
    class="glass-card-3d w-full max-w-4xl p-6 sm:p-10 relative overflow-hidden"
  >
    <div class="pointer-events-none absolute inset-0 opacity-10 ninja-speedlines-bg" aria-hidden="true"></div>

    <div class="relative z-10 flex flex-col items-center">
      <div class="flex flex-col sm:flex-row items-center justify-center gap-5 mb-5">
        <div class="am-well relative w-28 h-28 flex items-center justify-center p-2" style="border-radius: 9999px;">
          <svg class="w-full h-full" viewBox="0 0 100 100" fill="none">
            <circle cx="50" cy="50" r="42" stroke="var(--am-line-strong)" stroke-width="2" stroke-dasharray="4 4" />
            <circle cx="50" cy="50" r="28" stroke="var(--am-line-strong)" stroke-width="1.5" />
            <circle cx="50" cy="50" r="14" stroke="var(--am-line-strong)" stroke-width="1.5" />

            <g class="radar-sweep" style="transform-origin: 50px 50px;">
              <path d="M 50 50 L 50 8 A 42 42 0 0 1 85 25 Z" fill="url(#radar-grad-404)" opacity="0.35" />
              <line x1="50" y1="50" x2="50" y2="8" stroke="var(--theme-grad-1, #38bdf8)" stroke-width="2.5" stroke-linecap="round" />
            </g>

            <circle cx="50" cy="50" r="4" fill="var(--theme-focus, #38bdf8)" class="pulse-glow" />

            <defs>
              <linearGradient id="radar-grad-404" x1="50" y1="50" x2="85" y2="25" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="var(--theme-grad-1, #38bdf8)" stop-opacity="0" />
                <stop offset="50%" stop-color="var(--theme-grad-2, #818cf8)" stop-opacity="0.65" />
                <stop offset="100%" stop-color="var(--theme-grad-4, #f472b6)" stop-opacity="0.9" />
              </linearGradient>
            </defs>
          </svg>
        </div>

        <div class="text-center sm:text-left">
          <span class="am-well-pill inline-block px-3 py-1 text-xs font-mono font-extrabold tracking-widest uppercase mb-2" style="color: var(--theme-focus);">
            STATUS {status}
          </span>
          <h2 class="font-display text-3xl sm:text-4xl font-extrabold tracking-tight" style="color: var(--am-ink);">
            {errorTitle}
          </h2>
          <p class="text-xs font-mono mt-1" style="color: var(--theme-focus);">
            {featuredNinja.name} ({featuredNinja.role}): "{featuredNinja.tagline}"
          </p>
        </div>
      </div>

      <p class="text-sm font-medium max-w-xl leading-relaxed mb-6" style="color: var(--am-ink-2);">
        {errorDescription}
      </p>

      <!-- All 9 Animated Shinobi Models Showcase (Custom 404 Squad Parade) -->
      <div
        data-testid="error-all9-ninja-parade"
        class="am-well w-full grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2 mb-7 p-3"
      >
        {#each NINJA_ROSTER as ninja, idx (ninja.id)}
          {@const isActive = activeNinjaId === ninja.id}
          {@const isAction = hoveredNinjaId === ninja.id || isActive}
          <button
            type="button"
            use:animeEntrance={{ direction: idx % 2 === 0 ? 'up' : 'down', distance: 26, delay: idx * 55, duration: 480 }}
            onclick={() => { activeNinjaId = ninja.id; }}
            onpointerenter={() => { hoveredNinjaId = ninja.id; }}
            onpointerleave={() => { if (hoveredNinjaId === ninja.id) hoveredNinjaId = ''; }}
            data-testid="error-ninja-{ninja.id}"
            aria-label="Focus {ninja.name}"
            class="group relative flex flex-col items-center justify-end pt-2.5 pb-2 px-1 rounded-[14px] border transition-all duration-200 cursor-pointer overflow-hidden"
            style="
              background: {isActive
                ? 'var(--theme-4gradient)'
                : 'linear-gradient(180deg, var(--am-key-top) 0%, var(--am-key-bottom) 100%)'};
              border-color: {isActive ? 'rgba(255,255,255,0.30)' : 'var(--am-line-strong)'};
              box-shadow: {isActive
                ? '0 3px 0 color-mix(in srgb, var(--theme-grad-1) 68%, #0b0e14), 0 8px 16px -4px color-mix(in srgb, var(--theme-grad-2) 50%, transparent)'
                : 'var(--am-key-shadow-sm)'};
            "
          >
            <AnimatedNinjaSprite
              src={isAction ? ninja.actionSrc : ninja.frontSrc}
              alt="{ninja.name}: {ninja.role}"
              working={isActive}
              phaseIndex={idx}
              wrapperClass="relative z-10"
              imgClass="h-20 sm:h-24 w-auto object-contain select-none transition-transform duration-300 group-hover:scale-110 drop-shadow-[0_6px_10px_rgba(0,0,0,0.4)]"
              loading="eager"
            />
            <span class="relative z-10 mt-1 text-[10px] font-bold truncate w-full" style="color: {isActive ? '#ffffff' : 'var(--am-ink)'};">
              {ninja.name}
            </span>
          </button>
        {/each}
      </div>

      <!-- Diagnostic pill -->
      <div class="am-well-pill inline-flex flex-wrap items-center justify-center gap-3 px-4 py-2 text-xs font-mono mb-6" style="color: var(--am-ink-2);">
        <span>PATH: <strong style="color: var(--am-ink);">{page.url.pathname}</strong></span>
        <span aria-hidden="true">·</span>
        <span>ID: <strong style="color: var(--theme-focus);">{errorId}</strong></span>
        {#if errorMessage && !is404}
          <span aria-hidden="true">·</span>
          <span>{errorMessage}</span>
        {/if}
      </div>

      <!-- Tactile Keycap Action Buttons -->
      <div class="flex flex-wrap items-center justify-center gap-3">
        <a
          href="/dashboard"
          use:magneticHover={{ strength: 3, lift: 2 }}
          class="btn-3d-primary px-5 py-2.5 text-xs font-extrabold tracking-wider uppercase inline-flex items-center gap-2 cursor-pointer"
        >
          <span>Go to Dashboard</span>
        </a>

        <button
          type="button"
          use:magneticHover={{ strength: 2, lift: 2 }}
          onclick={handleGoBack}
          class="btn-3d-secondary px-4 py-2.5 text-xs font-bold cursor-pointer"
        >
          Go Back
        </button>

        <button
          type="button"
          use:magneticHover={{ strength: 2, lift: 2 }}
          onclick={handleRetry}
          disabled={isRetrying}
          class="btn-3d-secondary px-4 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-60"
        >
          {isRetrying ? 'Retrying…' : 'Retry'}
        </button>

        <button
          type="button"
          use:magneticHover={{ strength: 2, lift: 2 }}
          onclick={copySanitizedDetails}
          class="btn-3d-secondary px-4 py-2.5 text-xs font-bold cursor-pointer"
        >
          Copy Details
        </button>
      </div>
    </div>
  </div>
</div>

<style>
  @keyframes radar-rotate {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }

  .radar-sweep {
    animation: radar-rotate 3.2s linear infinite;
  }

  .pulse-glow {
    animation: konoha-pulse-subtle 2.2s ease-in-out infinite;
  }
</style>
