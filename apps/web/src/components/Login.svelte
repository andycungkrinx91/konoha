<script>
  import { onMount } from 'svelte';
  import { fly, fade } from 'svelte/transition';
  import { authState } from '#lib/state/authState.svelte.js';
  import { themeState } from '#lib/state/themeState.svelte.js';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { backgroundScene } from '#lib/shared/ui/SharedRasenganBackground.svelte';
  import {
    createChakraSpring,
    triggerSubmitShockwave,
    magneticHover,
    animeEntrance,
    motionDuration
  } from '#lib/shared/motion/index.js';
  import { NINJA_ROSTER, pickRandomNinja } from '#lib/shared/ui/ninjaRoster.js';

  const PHASE_FRACTURE_MS = 900;
  const PHASE_IMPACT_MS = 1400;
  const PHASE_REVEAL_MS = 2100;
  const TIMELINE_MS = 3000;

  let password = $state('');
  let showPassword = $state(false);
  let setupNewPassword = $state('');
  let setupConfirmPassword = $state('');
  let showSetupPasswords = $state(false);
  let isSubmitting = $state(false);
  let authPhase = $state('idle');
  let errorMessage = $state('');
  let successMessage = $state('');
  let reducedMotion = $state(false);
  let isFocused = $state(false);
  let shakeKey = $state(0);
  let sentinel = $state(NINJA_ROSTER[0]);
  let submitBtnEl = $state(null);
  let setupBtnEl = $state(null);

  const cardTilt = createChakraSpring({ x: 0, y: 0, scale: 1 }, { stiffness: 0.16, damping: 0.72 });

  const chargePct = $derived.by(() => {
    if (authPhase === 'charging') return 35;
    if (authPhase === 'fracture') return 65;
    if (authPhase === 'impact') return 88;
    if (authPhase === 'reveal' || authPhase === 'success') return 100;
    const activeLen = authState.isBootstrap ? setupNewPassword.length : password.length;
    return Math.min(100, activeLen * 11);
  });

  const sentinelInAction = $derived(isSubmitting || authPhase !== 'idle' || isFocused);

  const setupValidation = $derived.by(() => {
    if (!setupNewPassword && !setupConfirmPassword) {
      return { valid: false, message: 'Minimum 8 characters required; must differ from default bootstrap passphrase.' };
    }
    if (setupNewPassword.length < 8) {
      return { valid: false, message: `New password needs ${8 - setupNewPassword.length} more character(s).` };
    }
    if (setupConfirmPassword && setupNewPassword !== setupConfirmPassword) {
      return { valid: false, message: 'New password and confirmation do not match.' };
    }
    if (setupConfirmPassword && setupNewPassword === setupConfirmPassword) {
      return { valid: true, message: 'Password policy satisfied and confirmation verified.' };
    }
    return { valid: false, message: 'Confirm your new password to complete initialization.' };
  });

  function triggerErrorShake() {
    shakeKey += 1;
  }

  async function handleInitialSetupSubmit(e) {
    e.preventDefault();
    if (isSubmitting) return;
    errorMessage = '';
    successMessage = '';
    if (!setupValidation.valid) {
      errorMessage = setupValidation.message;
      triggerErrorShake();
      return;
    }
    isSubmitting = true;
    authPhase = 'charging';
    triggerSubmitShockwave(setupBtnEl);
    try {
      await authState.setupInitialPassword(setupNewPassword, setupConfirmPassword);
      authPhase = 'success';
      setupNewPassword = '';
      setupConfirmPassword = '';
      successMessage = 'Initial administrator password configured. Sign in with your new passphrase.';
      toast.success(successMessage);
    } catch (err) {
      errorMessage = err?.message || 'Failed to initialize administrator password.';
      triggerErrorShake();
      toast.error(errorMessage);
    } finally {
      authPhase = 'idle';
      isSubmitting = false;
    }
  }

  let passwordInputEl = $state(null);
  let setupPasswordEl = $state(null);
  let authAttempt = 0;

  const phaseLabel = $derived(
    authPhase === 'charging' ? 'Charging chakra core'
      : authPhase === 'fracture' ? 'Fracturing the seal'
        : authPhase === 'impact' ? 'Releasing impact shockwave'
          : authPhase === 'reveal' ? 'Verifying gateway access'
            : authPhase === 'stable-loading' ? 'Synchronizing with gateway'
              : ''
  );

  function handlePointerMove(e) {
    if (reducedMotion || typeof window === 'undefined') return;
    const x = (e.clientX / window.innerWidth - 0.5) * 2;
    const y = (e.clientY / window.innerHeight - 0.5) * 2;
    cardTilt.set({ x: x * 7, y: -y * 7, scale: 1 });
  }

  function handleTouchMove(e) {
    if (reducedMotion || !e.touches || !e.touches[0] || typeof window === 'undefined') return;
    const touch = e.touches[0];
    const x = (touch.clientX / window.innerWidth - 0.5) * 2;
    const y = (touch.clientY / window.innerHeight - 0.5) * 2;
    cardTilt.set({ x: x * 4, y: -y * 4, scale: 1 });
  }

  function runTimelineGate(attempt, startedAt) {
    return new Promise((resolve) => {
      const remaining = Math.max(0, TIMELINE_MS - (performance.now() - startedAt));
      setTimeout(() => {
        if (attempt === authAttempt) resolve();
      }, remaining);
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (isSubmitting) return;

    if (!password) {
      errorMessage = 'Enter your passphrase to continue.';
      triggerErrorShake();
      toast.warning('Enter your passphrase to continue.');
      passwordInputEl?.focus();
      return;
    }

    const attempt = ++authAttempt;
    const startedAt = performance.now();
    isSubmitting = true;
    errorMessage = '';
    authPhase = 'charging';
    cardTilt.set({ x: 0, y: 0, scale: 1.02 });
    triggerSubmitShockwave(submitBtnEl);
    backgroundScene.playImpact();

    const fractureTimer = setTimeout(() => {
      if (attempt === authAttempt && authPhase === 'charging') authPhase = 'fracture';
    }, PHASE_FRACTURE_MS);
    const impactTimer = setTimeout(() => {
      if (attempt === authAttempt && (authPhase === 'charging' || authPhase === 'fracture')) authPhase = 'impact';
    }, PHASE_IMPACT_MS);
    const revealTimer = setTimeout(() => {
      if (attempt === authAttempt && authPhase !== 'stable-loading') authPhase = 'reveal';
    }, PHASE_REVEAL_MS);
    const stableTimer = setTimeout(() => {
      if (attempt === authAttempt && !authSettled) authPhase = 'stable-loading';
    }, TIMELINE_MS);

    let authSettled = false;
    const authPromise = authState.login(password, true)
      .then((data) => ({ ok: true, data }))
      .catch((err) => ({ ok: false, error: err }))
      .finally(() => { authSettled = true; });

    const earlyResult = await Promise.race([authPromise, runTimelineGate(attempt, startedAt)]);
    if (attempt !== authAttempt) return;

    const outcome = earlyResult && typeof earlyResult.ok === 'boolean'
      ? earlyResult
      : await authPromise;
    if (attempt !== authAttempt) return;

    clearTimeout(fractureTimer);
    clearTimeout(impactTimer);
    clearTimeout(revealTimer);
    clearTimeout(stableTimer);

    if (!outcome.ok) {
      authPhase = 'idle';
      isSubmitting = false;
      cardTilt.set({ x: 0, y: 0, scale: 1 });
      triggerErrorShake();
      const status = outcome.error?.status;
      if (status === 429) {
        const retryAfter = outcome.error?.data?.retry_after || '60';
        errorMessage = `Too many attempts. Gateway cooling down — retry in ${retryAfter}s.`;
        toast.warning(errorMessage);
      } else if (status === 0 || outcome.error?.errorId === 'err_offline') {
        errorMessage = 'Gateway server is unreachable or offline.';
        toast.error(errorMessage);
      } else {
        errorMessage = 'Invalid passphrase (invalid password). Access denied.';
        toast.error('Invalid passphrase. Access denied.');
      }
      passwordInputEl?.focus();
      passwordInputEl?.select();
      return;
    }

    await runTimelineGate(attempt, startedAt);
    if (attempt !== authAttempt) return;

    authPhase = 'idle';
    isSubmitting = false;
    password = '';
    authState.commitLogin(outcome.data);
  }

  function handlePasswordInput() {
    if (errorMessage) errorMessage = '';
  }

  function cycleSentinel() {
    sentinel = pickRandomNinja(sentinel.id);
  }

  onMount(() => {
    sentinel = pickRandomNinja();
    const motionQuery = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    reducedMotion = Boolean(motionQuery?.matches);
    const onMotionChange = (ev) => { reducedMotion = ev.matches; };
    motionQuery?.addEventListener?.('change', onMotionChange);

    (setupPasswordEl ?? passwordInputEl)?.focus();

    return () => {
      motionQuery?.removeEventListener?.('change', onMotionChange);
    };
  });
</script>

<svelte:window onpointermove={handlePointerMove} ontouchmove={handleTouchMove} />

<div
  class="relative min-h-screen w-full flex items-center justify-center p-4 py-10 overflow-hidden"
  style="background: transparent; color: var(--theme-text);"
>
  <div
    class="relative z-10 w-full max-w-md transition-opacity duration-300"
    class:opacity-75={authPhase !== 'idle'}
    style="transform: perspective(1100px) rotateY({cardTilt.current.x}deg) rotateX({cardTilt.current.y}deg) scale({cardTilt.current.scale}); transform-style: preserve-3d;"
  >
    {#key shakeKey}
      <div
        role="region"
        aria-label="Konoha Console Authentication"
        class="relative rounded-[6px] p-6 sm:p-8 border shadow-2xl overflow-hidden {shakeKey > 0 ? 'animate-anime-shake' : ''}"
        style="
          background-color: {themeState.currentMode === 'light' ? 'rgba(255, 255, 255, 0.96)' : 'var(--theme-surface)'};
          background-image: {themeState.currentMode === 'light'
            ? 'linear-gradient(155deg, rgba(255, 255, 255, 0.96) 0%, color-mix(in srgb, var(--theme-grad-1) 6%, #ffffff) 48%, color-mix(in srgb, var(--theme-grad-4) 9%, #ffffff) 100%)'
            : 'linear-gradient(155deg, color-mix(in srgb, var(--theme-grad-1) 14%, var(--theme-surface)) 0%, color-mix(in srgb, var(--theme-surface) 94%, transparent) 52%, color-mix(in srgb, var(--theme-grad-4) 16%, var(--theme-surface)) 100%)'};
          backdrop-filter: blur(20px);
          -webkit-backdrop-filter: blur(20px);
          border-color: color-mix(in srgb, var(--theme-grad-2) 48%, var(--color-border));
          color: var(--theme-text);
          box-shadow: var(--theme-modal-shadow), 0 0 42px -12px color-mix(in srgb, var(--theme-grad-1) 42%, transparent);
        "
      >
        <div class="absolute top-0 left-0 right-0 h-1 animate-gradient-flow" style="background: var(--theme-4gradient-bar);" aria-hidden="true"></div>

        <!-- Interactive Ninja Sentinel Header -->
        <header class="flex flex-col items-center text-center mb-5">
          <button
            type="button"
            onclick={cycleSentinel}
            title="Click to summon another Konoha sentinel"
            aria-label="Switch Konoha sentinel ({sentinel.name})"
            class="group relative w-24 h-24 mb-3 flex items-center justify-center cursor-pointer focus:outline-none"
          >
            <div
              class="absolute inset-0 rounded-full p-[2px] ninja-chakra-orbit"
              style="background: var(--theme-4gradient);"
              aria-hidden="true"
            >
              <div class="w-full h-full rounded-full" style="background: var(--theme-surface);"></div>
            </div>
            <div
              class="absolute inset-2 rounded-full blur-md transition-opacity duration-300 {sentinelInAction ? 'opacity-55' : 'opacity-25'} ninja-aura-pulse"
              style="background: var(--theme-4gradient);"
              aria-hidden="true"
            ></div>
            {#key sentinel.id}
              <img
                use:animeEntrance={{ direction: 'up', distance: 16, duration: 380 }}
                src={sentinelInAction ? sentinel.actionSrc : sentinel.frontSrc}
                alt="{sentinel.name} gateway sentinel"
                class="relative z-10 h-20 w-auto object-contain select-none transition-transform duration-300 ninja-float-kinetic {sentinelInAction ? 'scale-110 -translate-y-0.5' : 'group-hover:scale-105'} drop-shadow-[0_8px_14px_rgba(0,0,0,0.45)]"
                loading="eager"
              />
            {/key}
          </button>

          <h1 class="text-xl font-black tracking-tight" style="color: var(--theme-text);">
            KONOHA CONSOLE
          </h1>
          <p class="text-[11px] font-mono font-semibold mt-0.5" style="color: var(--theme-focus);">
            {sentinel.name} · {sentinel.role}
          </p>

          <!-- Live 4-gradient chakra charge bar reactive to typing & submit -->
          <div class="w-full max-w-[220px] h-1 rounded-full mt-3 overflow-hidden" style="background: color-mix(in srgb, var(--color-border) 45%, transparent);">
            <div
              class="h-full rounded-full transition-all duration-300"
              style="width: {Math.max(12, chargePct)}%; background: var(--theme-4gradient-bar);"
            ></div>
          </div>
        </header>

        {#if errorMessage}
          <div
            in:fly={{ y: -8, duration: motionDuration(220) }}
            role="alert"
            class="mb-4 p-3 rounded-[3px] border text-xs font-semibold text-center"
            style="border-color: color-mix(in srgb, var(--theme-danger) 45%, transparent); background-color: color-mix(in srgb, var(--theme-danger) 10%, var(--theme-surface)); color: var(--theme-danger);"
          >
            {errorMessage}
          </div>
        {/if}

        {#if successMessage}
          <div
            in:fade={{ duration: motionDuration(220) }}
            role="status"
            class="mb-4 p-3 rounded-[3px] border text-xs font-semibold text-center"
            style="border-color: color-mix(in srgb, var(--theme-success, #10b981) 45%, transparent); background-color: color-mix(in srgb, var(--theme-success, #10b981) 10%, var(--theme-surface)); color: var(--theme-success, #10b981);"
          >
            {successMessage}
          </div>
        {/if}

        {#if authState.isBootstrap}
          <form onsubmit={handleInitialSetupSubmit} class="space-y-4" data-testid="first-run-setup-form" novalidate>
            <div>
              <label for="setup-new-password" class="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style="color: var(--theme-text-secondary);">
                New Password
              </label>
              <div class="relative">
                <input
                  id="setup-new-password"
                  name="newPassword"
                  bind:this={setupPasswordEl}
                  type={showSetupPasswords ? 'text' : 'password'}
                  bind:value={setupNewPassword}
                  onfocus={() => { isFocused = true; }}
                  onblur={() => { isFocused = false; }}
                  oninput={() => { if (errorMessage) errorMessage = ''; }}
                  placeholder="Enter new administrator password"
                  disabled={isSubmitting}
                  required
                  minlength="8"
                  autocomplete="new-password"
                  class="w-full pl-4 pr-11 py-3 rounded-[3px] text-sm font-mono border transition-all placeholder:text-slate-500 login-field-effect input-theme"
                  style="background-color: var(--color-surface, #ffffff); color: var(--theme-text, #0f172a); border-color: var(--theme-border-strong, #94a3b8);"
                />
                <button
                  type="button"
                  onclick={() => { showSetupPasswords = !showSetupPasswords; }}
                  class="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-[3px] cursor-pointer transition-colors hover:brightness-110"
                  style="color: var(--theme-text-secondary);"
                  aria-label={showSetupPasswords ? 'Hide setup passwords' : 'Show setup passwords'}
                >
                  <span class="text-[10px] font-mono font-bold uppercase">{showSetupPasswords ? 'Hide' : 'Show'}</span>
                </button>
              </div>
            </div>

            <div>
              <label for="setup-confirm-password" class="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style="color: var(--theme-text-secondary);">
                Confirm Password
              </label>
              <input
                id="setup-confirm-password"
                name="confirmPassword"
                type={showSetupPasswords ? 'text' : 'password'}
                bind:value={setupConfirmPassword}
                onfocus={() => { isFocused = true; }}
                onblur={() => { isFocused = false; }}
                oninput={() => { if (errorMessage) errorMessage = ''; }}
                placeholder="Confirm new administrator password"
                disabled={isSubmitting}
                required
                minlength="8"
                autocomplete="new-password"
                class="w-full px-4 py-3 rounded-[3px] text-sm font-mono border transition-all placeholder:text-slate-500 login-field-effect input-theme"
                style="background-color: var(--color-surface, #ffffff); color: var(--theme-text, #0f172a); border-color: var(--theme-border-strong, #94a3b8);"
              />
            </div>

            <p class="text-[11px] font-mono" style="color: {setupValidation.valid ? 'var(--theme-success, #10b981)' : 'var(--theme-text-secondary)'};">
              {setupValidation.message}
            </p>

            <button
              bind:this={setupBtnEl}
              use:magneticHover={{ strength: 3, lift: 2 }}
              type="submit"
              disabled={isSubmitting || !setupValidation.valid}
              class="btn-3d-primary w-full py-3 rounded-[3px] text-xs font-black tracking-widest uppercase text-white shadow-xl transition-all duration-200 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              style="background: var(--theme-btn-3d-bg, var(--theme-4gradient)); color: #ffffff;"
            >
              {#if isSubmitting}
                <span>Initializing Administrator Credentials…</span>
              {:else}
                <span>Initialize Password</span>
              {/if}
            </button>
          </form>
        {:else}
          <form onsubmit={handleSubmit} class="space-y-4" novalidate>
            <div>
              <div class="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                <label for="login-password" class="text-[11px] font-bold lowercase tracking-wider" style="color: var(--theme-text-secondary);">
                  passphrase
                </label>
                <span
                  class="text-[10px] font-mono font-bold px-2 py-0.5 rounded-[3px] badge-3d-subtle lowercase select-none"
                  title="custom hardened passphrase active"
                >
                  passphrase protected
                </span>
              </div>

              <div class="relative">
                <input
                  id="login-password"
                  bind:this={passwordInputEl}
                  type={showPassword ? 'text' : 'password'}
                  bind:value={password}
                  onfocus={() => { isFocused = true; }}
                  onblur={() => { isFocused = false; }}
                  oninput={handlePasswordInput}
                  placeholder="Enter passphrase"
                  disabled={isSubmitting}
                  required
                  aria-invalid={errorMessage ? 'true' : undefined}
                  class="w-full pl-4 pr-11 py-3 rounded-[3px] text-sm font-mono border transition-all placeholder:text-slate-500 login-field-effect input-theme"
                  style="
                    background-color: var(--color-surface, #ffffff);
                    color: var(--theme-text, #0f172a);
                    border-color: var(--theme-border-strong, #94a3b8);
                  "
                  autocomplete="current-password"
                  autocapitalize="off"
                  spellcheck="false"
                />
                <button
                  type="button"
                  onclick={() => { showPassword = !showPassword; }}
                  class="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-[3px] cursor-pointer transition-colors hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-[var(--theme-focus)]"
                  style="color: var(--theme-text-secondary);"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  aria-controls="login-password"
                >
                  {#if showPassword}
                    <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18" />
                    </svg>
                  {:else}
                    <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </svg>
                  {/if}
                </button>
              </div>
            </div>

            <button
              bind:this={submitBtnEl}
              use:magneticHover={{ strength: 3, lift: 2 }}
              type="submit"
              disabled={isSubmitting}
              class="btn-3d-primary w-full py-3 rounded-[3px] text-xs font-black tracking-widest uppercase text-white shadow-xl transition-all duration-200 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2 focus:outline-none focus:ring-2 focus:ring-[var(--theme-focus)] focus:ring-offset-2"
              style="background: var(--theme-btn-3d-bg, var(--theme-4gradient)); color: #ffffff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);"
            >
              {#if isSubmitting}
                <svg class="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                  <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                  <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                </svg>
                <span>Authenticating…</span>
              {:else}
                <span>Login</span>
              {/if}
            </button>
          </form>
        {/if}
      </div>
    {/key}
  </div>

  {#if authPhase !== 'idle'}
    <div
      transition:fade={{ duration: motionDuration(200) }}
      class="fixed inset-0 z-20 pointer-events-none flex flex-col justify-end items-center pb-10 sm:pb-14"
      aria-live="polite"
      aria-atomic="true"
    >
      <div
        class="px-5 py-2.5 rounded-full border text-xs sm:text-sm font-mono tracking-widest uppercase font-semibold flex items-center gap-3 shadow-xl"
        style="background: color-mix(in srgb, var(--theme-surface) 90%, transparent); border-color: color-mix(in srgb, var(--theme-grad-2) 55%, var(--color-border)); color: var(--theme-text);"
      >
        <span
          class="w-2.5 h-2.5 rounded-full animate-pulse"
          style="background: var(--theme-4gradient);"
          aria-hidden="true"
        ></span>
        <span>{phaseLabel}…</span>
      </div>
    </div>
  {/if}
</div>
