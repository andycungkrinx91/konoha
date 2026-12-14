<script lang="ts">
  import { onMount } from 'svelte';
  import { fly, fade } from 'svelte/transition';
  import { getErrorMessage } from '#lib/api.ts';
  import { authState } from '#lib/state/authState.svelte.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import {
    createChakraSpring,
    triggerSubmitShockwave,
    magneticHover,
    animeEntrance,
    motionDuration
  } from '#lib/shared/motion/index.ts';
  import { NINJA_ROSTER, pickRandomNinja } from '#lib/shared/ui/ninjaRoster.ts';
  import AnimatedNinjaSprite from '#lib/shared/ui/AnimatedNinjaSprite.svelte';
  import { StarRepoFooter } from '#lib/shared/ui/index.ts';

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
  let submitBtnEl = $state<HTMLButtonElement | null>(null);
  let setupBtnEl = $state<HTMLButtonElement | null>(null);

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

  async function handleInitialSetupSubmit(e: SubmitEvent) {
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
    } catch (err: unknown) {
      errorMessage = getErrorMessage(err, 'Failed to initialize administrator password.');
      triggerErrorShake();
      toast.error(errorMessage);
    } finally {
      authPhase = 'idle';
      isSubmitting = false;
    }
  }

  let passwordInputEl = $state<HTMLInputElement | null>(null);
  let setupPasswordEl = $state<HTMLInputElement | null>(null);
  let authAttempt = 0;

  const phaseLabel = $derived(
    authPhase === 'charging' ? 'Charging chakra core'
      : authPhase === 'fracture' ? 'Fracturing the seal'
        : authPhase === 'impact' ? 'Releasing impact shockwave'
          : authPhase === 'reveal' ? 'Verifying gateway access'
            : authPhase === 'stable-loading' ? 'Synchronizing with gateway'
              : ''
  );

  function handlePointerMove(e: PointerEvent) {
    if (reducedMotion || typeof window === 'undefined') return;
    const x = (e.clientX / window.innerWidth - 0.5) * 2;
    const y = (e.clientY / window.innerHeight - 0.5) * 2;
    cardTilt.set({ x: x * 3.5, y: -y * 3.5, scale: 1 });
  }

  function handleTouchMove(e: TouchEvent) {
    if (reducedMotion || !e.touches || !e.touches[0] || typeof window === 'undefined') return;
    const touch = e.touches[0];
    const x = (touch.clientX / window.innerWidth - 0.5) * 2;
    const y = (touch.clientY / window.innerHeight - 0.5) * 2;
    cardTilt.set({ x: x * 2.5, y: -y * 2.5, scale: 1 });
  }

  function runTimelineGate(attempt: number, startedAt: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const remaining = Math.max(0, TIMELINE_MS - (performance.now() - startedAt));
      setTimeout(() => {
        if (attempt === authAttempt) resolve();
      }, remaining);
    });
  }

  async function handleSubmit(e: SubmitEvent) {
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
    cardTilt.set({ x: 0, y: 0, scale: 1.015 });
    triggerSubmitShockwave(submitBtnEl);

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
    const authPromise: Promise<{ ok: boolean; data?: any; error?: any }> = authState.login(password, true)
      .then((data) => ({ ok: true, data }))
      .catch((err) => ({ ok: false, error: err }))
      .finally(() => { authSettled = true; });

    const earlyResult: any = await Promise.race([authPromise, runTimelineGate(attempt, startedAt)]);
    if (attempt !== authAttempt) return;

    const outcome: { ok: boolean; data?: any; error?: any } = earlyResult && typeof earlyResult.ok === 'boolean'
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
        errorMessage = `Too many attempts. Gateway cooling down, retry in ${retryAfter}s.`;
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
    const onMotionChange = (ev: MediaQueryListEvent) => { reducedMotion = ev.matches; };
    motionQuery?.addEventListener?.('change', onMotionChange);

    (setupPasswordEl ?? passwordInputEl)?.focus();

    return () => {
      motionQuery?.removeEventListener?.('change', onMotionChange);
    };
  });
</script>

<svelte:window onpointermove={handlePointerMove} ontouchmove={handleTouchMove} />

<!-- Atmosphere Tactile Soft-Clay Login Console (1:1 Design Parity with Dashboard) -->
<div
  class="relative min-h-dvh w-full flex flex-col items-center justify-center p-4 py-6 sm:p-6 lg:p-10 overflow-x-hidden overflow-y-auto"
  style="background: transparent; color: var(--am-ink);"
>
  <div
    class="relative z-10 w-full max-w-[920px] transition-opacity duration-300"
    class:opacity-80={authPhase !== 'idle'}
    style="transform: perspective(1200px) rotateY({cardTilt.current.x}deg) rotateX({cardTilt.current.y}deg) scale({cardTilt.current.scale}); transform-style: preserve-3d;"
  >
    {#key shakeKey}
      <div
        role="region"
        aria-label="Konoha Console Authentication"
        class="glass-card-3d grid grid-cols-1 lg:grid-cols-12 overflow-hidden {shakeKey > 0 ? 'animate-anime-shake' : ''}"
        style="background-color: var(--am-glass-card-bg, var(--am-surface)); color: var(--am-ink);"
      >
        <!-- Left Atmosphere Clay Showcase Panel (matches Dashboard Shinobi Stage) -->
        <div
          class="lg:col-span-5 p-6 sm:p-8 flex flex-col justify-between gap-6 border-b lg:border-b-0 lg:border-r"
          style="border-color: var(--am-line); background: linear-gradient(165deg, color-mix(in srgb, var(--theme-grad-1) 8%, var(--am-glass-card-bg, var(--am-surface))) 0%, transparent 52%, color-mix(in srgb, var(--theme-grad-4) 9%, var(--am-glass-card-bg, var(--am-surface))) 100%);"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <div
                class="w-10 h-10 rounded-[14px] overflow-hidden flex items-center justify-center shrink-0 p-[2px]"
                style="background: var(--theme-4gradient); box-shadow: 0 3px 0 color-mix(in srgb, var(--theme-grad-1) 68%, #0b0e14), 0 8px 18px -4px color-mix(in srgb, var(--theme-grad-2) 50%, transparent);"
              >
                <div class="w-full h-full rounded-[11px] flex items-center justify-center overflow-hidden p-0.5" style="background: var(--am-well-bg);">
                  <picture>
                    <source srcset="/fox_kyubi_logo.webp" type="image/webp" />
                    <img src="/fox_kyubi_192.png" alt="Konoha Kyubi logo" class="w-full h-full object-contain drop-shadow-[0_2px_6px_rgba(255,90,18,0.45)]" width="36" height="36" loading="eager" />
                  </picture>
                </div>
              </div>
              <div>
                <p class="text-[10px] font-mono font-bold uppercase tracking-[0.12em]" style="color: var(--am-ink-3);">KONOHA GATEWAY</p>
                <p class="font-display text-sm font-extrabold" style="color: var(--am-ink);">MCP Orchestrator</p>
              </div>
            </div>
          </div>

          <!-- Interactive Carved-Well Sentinel Pedestal -->
          <div class="am-well p-5 flex flex-col items-center text-center relative overflow-hidden">
            <button
              type="button"
              onclick={cycleSentinel}
              title="Click to summon another Konoha sentinel"
              aria-label="Switch Konoha sentinel ({sentinel.name})"
              class="group relative w-28 h-28 mb-3 flex items-center justify-center cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--theme-focus)]"
            >
              <div
                class="absolute inset-0 rounded-full p-[3px] ninja-chakra-orbit"
                style="background: var(--theme-4gradient);"
                aria-hidden="true"
              >
                <div class="w-full h-full rounded-full" style="background: var(--am-surface); box-shadow: var(--am-raise);"></div>
              </div>
              <div
                class="absolute inset-2 rounded-full blur-md transition-opacity duration-300 {sentinelInAction ? 'opacity-45' : 'opacity-18'} ninja-aura-pulse"
                style="background: var(--theme-4gradient);"
                aria-hidden="true"
              ></div>
              {#key sentinel.id}
                <div use:animeEntrance={{ direction: 'up', distance: 16, duration: 380 }} class="relative z-10 flex items-end justify-center">
                  <AnimatedNinjaSprite
                    src={sentinelInAction ? sentinel.actionSrc : sentinel.frontSrc}
                    alt="{sentinel.name} gateway sentinel"
                    working={sentinelInAction}
                    phaseIndex={0}
                    imgClass="h-24 w-auto object-contain select-none transition-transform duration-300 {sentinelInAction ? 'scale-110 -translate-y-0.5' : 'group-hover:scale-105'} drop-shadow-[0_10px_16px_rgba(0,0,0,0.38)]"
                    loading="eager"
                  />
                </div>
              {/key}
            </button>

            <span class="font-display text-base font-extrabold" style="color: var(--am-ink);">{sentinel.name}</span>
            <span class="text-[11px] font-mono font-semibold mt-0.5" style="color: var(--theme-focus);">{sentinel.role}</span>
            <p class="text-[11.5px] mt-1.5 leading-snug max-w-[230px]" style="color: var(--am-ink-2);">{sentinel.tagline}</p>

            <!-- Mini 9-ninja quick switcher dots -->
            <div class="flex items-center justify-center gap-1.5 mt-3.5" role="group" aria-label="Choose sentinel">
              {#each NINJA_ROSTER as member (member.id)}
                <button
                  type="button"
                  onclick={() => { sentinel = member; }}
                  title={member.name}
                  aria-label="Select {member.name}"
                  aria-pressed={sentinel.id === member.id}
                  class="h-2 rounded-full transition-all duration-200 cursor-pointer"
                  style="width: {sentinel.id === member.id ? '20px' : '8px'}; background: {sentinel.id === member.id ? 'var(--theme-4gradient-bar)' : 'var(--am-line-strong)'};"
                ></button>
              {/each}
            </div>
          </div>

          <!-- Gateway Info Footer Pills -->
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono" style="color: var(--am-ink-3);">
            <span class="am-well-pill px-2.5 py-1">127.0.0.1:1404</span>
            <span class="am-well-pill px-2.5 py-1">Argon2id · 9 Agents</span>
          </div>
        </div>

        <!-- Right Atmosphere Auth Form Panel -->
        <div class="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
          <header class="mb-6 space-y-1.5">
            <div class="am-well-pill inline-flex items-center px-3 py-1 text-[10.5px] font-mono font-bold uppercase tracking-widest" style="color: var(--theme-focus);">
              <span>{authState.isBootstrap ? 'First-Run Initialization' : 'Secure Village Access'}</span>
            </div>
            <h1 class="font-display text-3xl font-extrabold tracking-tight leading-tight pt-1" style="color: var(--am-ink);">
              KONOHA CONSOLE
            </h1>
            <p class="text-[13px] font-medium" style="color: var(--am-ink-2);">
              {authState.isBootstrap
                ? 'Set your hardened administrator passphrase to unlock Mission Control.'
                : 'Enter your passphrase to unlock real-time telemetry, skills, and Shinobi agents.'}
            </p>

            <!-- Live 4-gradient chakra charge bar reactive to typing & submit -->
            <div class="w-full h-2 rounded-full mt-3 overflow-hidden progress-track-3d">
              <div
                class="h-full rounded-full transition-all duration-300"
                style="width: {Math.max(10, chargePct)}%; background: var(--theme-4gradient-bar);"
              ></div>
            </div>
          </header>

          {#if errorMessage}
            <div
              in:fly={{ y: -8, duration: motionDuration(220) }}
              role="alert"
              class="mb-4 p-3.5 rounded-[12px] border text-xs font-semibold"
              style="border-color: color-mix(in srgb, var(--theme-danger) 42%, transparent); background-color: color-mix(in srgb, var(--theme-danger) 12%, var(--am-well-bg)); color: var(--theme-danger);"
            >
              {errorMessage}
            </div>
          {/if}

          {#if successMessage}
            <div
              in:fade={{ duration: motionDuration(220) }}
              role="status"
              class="mb-4 p-3.5 rounded-[12px] border text-xs font-semibold"
              style="border-color: color-mix(in srgb, var(--theme-success, #10b981) 42%, transparent); background-color: color-mix(in srgb, var(--theme-success, #10b981) 12%, var(--am-well-bg)); color: var(--theme-success, #10b981);"
            >
              {successMessage}
            </div>
          {/if}

          {#if authState.isBootstrap}
            <form onsubmit={handleInitialSetupSubmit} class="space-y-4" data-testid="first-run-setup-form" novalidate>
              <div>
                <label for="setup-new-password" class="block text-[11.5px] font-bold uppercase tracking-wider mb-1.5" style="color: var(--am-ink-2);">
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
                    class="w-full pl-4 pr-14 py-3 text-sm font-mono login-field-effect input-theme"
                    style="background-color: var(--am-well-bg); color: var(--am-ink);"
                  />
                  <button
                    type="button"
                    onclick={() => { showSetupPasswords = !showSetupPasswords; }}
                    class="absolute right-2.5 top-1/2 -translate-y-1/2 px-2 py-1 rounded-[8px] cursor-pointer transition-colors hover-bg-muted"
                    style="color: var(--am-ink-2);"
                    aria-label={showSetupPasswords ? 'Hide setup passwords' : 'Show setup passwords'}
                  >
                    <span class="text-[10px] font-mono font-bold uppercase">{showSetupPasswords ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
              </div>

              <div>
                <label for="setup-confirm-password" class="block text-[11.5px] font-bold uppercase tracking-wider mb-1.5" style="color: var(--am-ink-2);">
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
                  class="w-full px-4 py-3 text-sm font-mono login-field-effect input-theme"
                  style="background-color: var(--am-well-bg); color: var(--am-ink);"
                />
              </div>

              <p class="text-[11.5px] font-mono" style="color: {setupValidation.valid ? 'var(--theme-success, #10b981)' : 'var(--am-ink-2)'};">
                {setupValidation.message}
              </p>

              <button
                bind:this={setupBtnEl}
                use:magneticHover={{ strength: 3, lift: 2 }}
                type="submit"
                disabled={isSubmitting || !setupValidation.valid}
                class="btn-3d-primary w-full py-3.5 text-xs font-extrabold tracking-widest uppercase text-white cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {#if isSubmitting}
                  <span>Initializing Administrator Credentials…</span>
                {:else}
                  <span>Initialize Password</span>
                {/if}
              </button>
            </form>
          {:else}
            <form onsubmit={handleSubmit} class="space-y-5" novalidate>
              <div>
                <div class="flex items-center justify-between gap-2 mb-2 flex-wrap">
                  <label for="login-password" class="text-[12px] font-bold lowercase tracking-wider" style="color: var(--am-ink-2);">passphrase</label>
                  <span class="text-[10px] font-mono font-bold px-2.5 py-0.5 badge-3d-subtle lowercase select-none" title="custom hardened passphrase active">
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
                    class="w-full pl-4 pr-11 py-3.5 text-sm font-mono login-field-effect input-theme"
                    style="background-color: var(--am-well-bg); color: var(--am-ink);"
                    autocomplete="current-password"
                    autocapitalize="off"
                    spellcheck="false"
                  />
                  <button
                    type="button"
                    onclick={() => { showPassword = !showPassword; }}
                    class="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-[8px] cursor-pointer transition-colors hover-bg-muted focus-visible:ring-2 focus-visible:ring-[var(--theme-focus)]"
                    style="color: var(--am-ink-2);"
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
                class="btn-3d-primary w-full py-3.5 text-xs font-extrabold tracking-widest uppercase text-white cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2 focus-visible:ring-2 focus-visible:ring-[var(--theme-focus)] focus-visible:ring-offset-2"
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
      </div>
    {/key}
  </div>

  <footer data-testid="konoha-login-footer" class="relative z-10 mt-4 w-full max-w-[920px]">
    <div class="glass-card-3d px-4 py-2.5 text-center">
      <StarRepoFooter />
    </div>
  </footer>

  {#if authPhase !== 'idle'}
    <div
      transition:fade={{ duration: motionDuration(200) }}
      class="fixed inset-0 z-20 pointer-events-none flex flex-col justify-end items-center pb-10 sm:pb-14"
      aria-live="polite"
      aria-atomic="true"
    >
      <div
        class="glass-overlay px-5 py-2.5 rounded-full text-xs sm:text-sm font-mono tracking-widest uppercase font-semibold flex items-center"
        style="color: var(--am-ink);"
      >
        <span>{phaseLabel}…</span>
      </div>
    </div>
  {/if}
</div>
