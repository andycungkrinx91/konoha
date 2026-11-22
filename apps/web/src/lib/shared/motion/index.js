/**
 * Shared Svelte 5 motion primitives (zero external npm dependencies).
 * Combines svelte/motion (Spring, Tween), svelte/easing, Web Animations API,
 * and View Transitions with strict prefers-reduced-motion compliance.
 */
import { Spring, Tween } from 'svelte/motion';
import { cubicOut } from 'svelte/easing';

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function observeReducedMotion(onChange) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {
      // No-op cleanup during SSR or environments without matchMedia
    };
  }
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  onChange(Boolean(mq.matches));
  const handler = (ev) => onChange(Boolean(ev.matches));
  mq.addEventListener?.('change', handler);
  return () => mq.removeEventListener?.('change', handler);
}

/**
 * Svelte action: reveals an element (or staggered child selector) on viewport entry
 * using native Web Animations API while skipping animation under reduced motion.
 */
export function motionReveal(node, options = {}) {
  if (typeof window === 'undefined' || prefersReducedMotion()) {
    node.style.opacity = '1';
    return {};
  }

  const yOffset = Number.isFinite(options.y) ? options.y : 14;
  const duration = Number.isFinite(options.duration) ? options.duration : 320;
  const staggerMs = Number.isFinite(options.staggerMs) ? options.staggerMs : 45;
  const staggerSelector = options.staggerSelector || '';

  const runAnimate = () => {
    const targets = staggerSelector
      ? Array.from(node.querySelectorAll(staggerSelector))
      : [node];
    targets.forEach((el, idx) => {
      if (typeof el.animate !== 'function') return;
      el.animate(
        [
          { opacity: 0, transform: `translate3d(0, ${yOffset}px, 0) scale(0.985)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
        ],
        {
          duration,
          delay: idx * staggerMs,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          fill: 'backwards'
        }
      );
    });
  };

  if (typeof IntersectionObserver === 'undefined') {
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
    { threshold: 0.08 }
  );
  observer.observe(node);

  return {
    destroy() {
      observer.disconnect();
    }
  };
}

function computeDockPose(el, pointerX) {
  if (!el || pointerX === null) return { scale: 1, lift: 0 };
  const rect = el.getBoundingClientRect();
  const dist = Math.abs(pointerX - (rect.left + rect.width / 2));
  const maxDist = 135;
  if (dist >= maxDist) return { scale: 1, lift: 0 };
  const influence = Math.cos((dist / maxDist) * (Math.PI / 2));
  const scale = Number((1 + influence * 0.28).toFixed(3));
  return { scale, lift: Number(((scale - 1) * -22).toFixed(1)) };
}

/**
 * Svelte 5 Spring physics controller for interactive dock magnification.
 */
export function createDockSprings(ids, opts = {}) {
  const stiffness = opts.stiffness ?? 0.24;
  const damping = opts.damping ?? 0.62;
  const springs = Object.fromEntries(
    ids.map((id) => [id, new Spring({ scale: 1, lift: 0 }, { stiffness, damping })])
  );
  return {
    springs,
    update(pointerX, refs, reduced = false) {
      const springOpts = reduced ? { instant: true } : undefined;
      for (const id of ids) {
        const pose = reduced ? { scale: 1, lift: 0 } : computeDockPose(refs[id], pointerX);
        springs[id]?.set(pose, springOpts);
      }
    },
    reset(reduced = false) {
      const springOpts = reduced ? { instant: true } : undefined;
      for (const id of ids) {
        springs[id]?.set({ scale: 1, lift: 0 }, springOpts);
      }
    }
  };
}

/**
 * Smooth Svelte 5 Tween numeric readout for live telemetry gauges.
 */
export function createMetricTween(initial = 0, duration = 360) {
  return new Tween(initial, {
    duration: prefersReducedMotion() ? 0 : duration,
    easing: cubicOut
  });
}

/**
 * Progressive View Transitions hook for SvelteKit onNavigate.
 * Skips cross-document/view transitions when reduced motion is enabled or unsupported.
 */
export function registerViewTransitions(onNavigateFn) {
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
    return new Promise((resolve) => {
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
export function motionDuration(ms) {
  return prefersReducedMotion() ? 0 : ms;
}
