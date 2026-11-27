/**
 * Shared Framer Motion-style Svelte 5 motion engine (zero external npm dependencies).
 * Combines svelte/motion (Spring, Tween), svelte/easing, Web Animations API,
 * interactive magnetic hover/tap physics, submit shockwaves, and View Transitions
 * with strict prefers-reduced-motion compliance.
 */
import { Spring, Tween } from 'svelte/motion';
import { cubicOut } from 'svelte/easing';

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function observeReducedMotion(onChange: (reduced: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {
      // No-op cleanup during SSR or environments without matchMedia
    };
  }
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  onChange(Boolean(mq.matches));
  const handler = (ev: MediaQueryListEvent) => onChange(Boolean(ev.matches));
  mq.addEventListener?.('change', handler);
  return () => mq.removeEventListener?.('change', handler);
}

export interface ChakraSpringOptions {
  stiffness?: number;
  damping?: number;
}

export interface MotionRevealOptions {
  y?: number;
  x?: number;
  scale?: number;
  duration?: number;
  delay?: number;
  staggerMs?: number;
  staggerSelector?: string;
  immediate?: boolean;
}

export interface AnimeEntranceOptions {
  direction?: 'left' | 'right' | 'up' | 'down';
  distance?: number;
  duration?: number;
  delay?: number;
}

export interface MagneticHoverOptions {
  strength?: number;
  lift?: number;
}

/**
 * Spring physics factory (Framer Motion spring equivalent powered by Svelte 5 Spring).
 */
export function createChakraSpring(initial = { x: 0, y: 0, scale: 1 }, opts: ChakraSpringOptions = {}) {
  return new Spring(initial, {
    stiffness: opts.stiffness ?? 0.22,
    damping: opts.damping ?? 0.68
  });
}

/**
 * Smooth Svelte 5 Tween numeric readout for live telemetry gauges.
 */
export function createMetricTween(initial = 0, duration = 380) {
  return new Tween(initial, {
    duration: prefersReducedMotion() ? 0 : duration,
    easing: cubicOut
  });
}

/**
 * Svelte action: Framer Motion-style viewport/mount reveal with optional stagger children.
 */
export function motionReveal(node: HTMLElement, options: MotionRevealOptions = {}) {
  if (typeof window === 'undefined' || prefersReducedMotion()) {
    node.style.opacity = '1';
    return {};
  }

  const yOffset = typeof options.y === 'number' && Number.isFinite(options.y) ? options.y : 18;
  const xOffset = typeof options.x === 'number' && Number.isFinite(options.x) ? options.x : 0;
  const scaleFrom = typeof options.scale === 'number' && Number.isFinite(options.scale) ? options.scale : 0.975;
  const duration = typeof options.duration === 'number' && Number.isFinite(options.duration) ? options.duration : 420;
  const baseDelay = typeof options.delay === 'number' && Number.isFinite(options.delay) ? options.delay : 0;
  const staggerMs = typeof options.staggerMs === 'number' && Number.isFinite(options.staggerMs) ? options.staggerMs : 55;
  const staggerSelector = options.staggerSelector || '';

  const runAnimate = () => {
    const targets = staggerSelector
      ? Array.from(node.querySelectorAll(staggerSelector))
      : [node];
    targets.forEach((el, idx) => {
      if (typeof el.animate !== 'function') return;
      el.animate(
        [
          {
            opacity: 0,
            transform: `translate3d(${xOffset}px, ${yOffset}px, 0) scale(${scaleFrom})`,
            filter: 'blur(3px)'
          },
          {
            opacity: 1,
            transform: 'translate3d(0, 0, 0) scale(1)',
            filter: 'blur(0px)'
          }
        ],
        {
          duration,
          delay: baseDelay + idx * staggerMs,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'backwards'
        }
      );
    });
  };

  if (typeof IntersectionObserver === 'undefined' || options.immediate) {
    runAnimate();
    return {};
  }

  let played = false;
  const observer = new IntersectionObserver(
    (entries) => {
      if (played) return;
      if (entries.some((entry) => entry.isIntersecting)) {
        played = true;
        runAnimate();
        observer.disconnect();
      }
    },
    { threshold: 0.05 }
  );
  observer.observe(node);

  return {
    destroy() {
      observer.disconnect();
    }
  };
}

/**
 * Svelte action: Anime-film kinetic dash-in entrance for characters and hero panels.
 */
export function animeEntrance(node: HTMLElement, options: AnimeEntranceOptions = {}) {
  if (typeof window === 'undefined' || prefersReducedMotion() || typeof node.animate !== 'function') {
    return {};
  }
  const dir = options.direction || 'right';
  const dist = typeof options.distance === 'number' && Number.isFinite(options.distance) ? options.distance : 36;
  const x = dir === 'left' ? -dist : dir === 'right' ? dist : 0;
  const y = dir === 'up' ? dist : dir === 'down' ? -dist : 6;
  const duration = typeof options.duration === 'number' && Number.isFinite(options.duration) ? options.duration : 520;
  const delay = typeof options.delay === 'number' && Number.isFinite(options.delay) ? options.delay : 0;

  const anim = node.animate(
    [
      {
        opacity: 0,
        transform: `translate3d(${x}px, ${y}px, 0) scale(0.92) skewX(${x ? (x > 0 ? -4 : 4) : 0}deg)`
      },
      {
        opacity: 1,
        transform: 'translate3d(0, 0, 0) scale(1.015) skewX(0deg)',
        offset: 0.72
      },
      {
        opacity: 1,
        transform: 'translate3d(0, 0, 0) scale(1) skewX(0deg)'
      }
    ],
    {
      duration,
      delay,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      fill: 'backwards'
    }
  );

  return {
    destroy() {
      anim?.cancel?.();
    }
  };
}

/**
 * Svelte action: Magnetic spring hover & tactile tap feedback (Framer Motion whileHover/whileTap).
 */
export function magneticHover(node: HTMLElement, options: MagneticHoverOptions = {}) {
  if (typeof window === 'undefined' || prefersReducedMotion()) {
    return {};
  }
  const strength = typeof options.strength === 'number' && Number.isFinite(options.strength) ? options.strength : 5;
  const lift = typeof options.lift === 'number' && Number.isFinite(options.lift) ? options.lift : 3;

  const onMove = (e: PointerEvent) => {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const rx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ry = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    node.style.transform = `translate3d(${(rx * strength).toFixed(1)}px, ${(ry * strength - lift).toFixed(1)}px, 0) scale(1.012)`;
  };

  const onLeave = () => {
    node.style.transform = '';
  };

  const onDown = () => {
    node.style.transform = 'translate3d(0, 1px, 0) scale(0.985)';
  };

  node.addEventListener('pointermove', onMove);
  node.addEventListener('pointerleave', onLeave);
  node.addEventListener('pointerdown', onDown);
  node.addEventListener('pointerup', onLeave);

  return {
    destroy() {
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
      node.removeEventListener('pointerdown', onDown);
      node.removeEventListener('pointerup', onLeave);
    }
  };
}

/**
 * Emit a brief 4-color gradient chakra shockwave ring from an interactive element (e.g., Login submit).
 */
export function triggerSubmitShockwave(originEl: Element | null | undefined): void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || prefersReducedMotion() || !originEl) {
    return;
  }
  const rect = originEl.getBoundingClientRect();
  const ring = document.createElement('span');
  ring.setAttribute('aria-hidden', 'true');
  ring.style.position = 'fixed';
  ring.style.left = `${rect.left + rect.width / 2}px`;
  ring.style.top = `${rect.top + rect.height / 2}px`;
  ring.style.width = '48px';
  ring.style.height = '48px';
  ring.style.marginLeft = '-24px';
  ring.style.marginTop = '-24px';
  ring.style.borderRadius = '9999px';
  ring.style.pointerEvents = 'none';
  ring.style.zIndex = '9998';
  ring.style.border = '3px solid transparent';
  ring.style.background = 'linear-gradient(var(--theme-bg, #0b1120), var(--theme-bg, #0b1120)) padding-box, var(--theme-4gradient) border-box';
  ring.style.boxShadow = '0 0 28px var(--color-primary-glow, rgba(56, 189, 248, 0.5))';
  document.body.appendChild(ring);

  const anim = ring.animate(
    [
      { opacity: 0.95, transform: 'scale(0.5)' },
      { opacity: 0.45, transform: 'scale(4.6)', offset: 0.6 },
      { opacity: 0, transform: 'scale(8.2)' }
    ],
    {
      duration: 680,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
    }
  );
  anim.onfinish = () => ring.remove();
  anim.oncancel = () => ring.remove();
}

/**
 * Progressive View Transitions hook for SvelteKit onNavigate.
 * Skips view transitions when reduced motion is enabled or unsupported.
 */
export function registerViewTransitions(
  onNavigateFn: (
    cb: (navigation: {
      from?: { url?: URL | null } | null;
      to?: { url?: URL | null } | null;
      complete: Promise<void>;
    }) => void | Promise<void>
  ) => void
): void {
  if (typeof onNavigateFn !== 'function') return;
  onNavigateFn((navigation) => {
    if (
      typeof document === 'undefined' ||
      typeof document.startViewTransition !== 'function' ||
      prefersReducedMotion()
    ) {
      return;
    }
    if (navigation.from?.url?.pathname === navigation.to?.url?.pathname) {
      return;
    }
    return new Promise<void>((resolve) => {
      document.startViewTransition(async () => {
        resolve();
        await navigation.complete;
      });
    });
  });
}

/**
 * Reduced-motion-safe transition duration helper for Svelte transition directives.
 */
export function motionDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}
