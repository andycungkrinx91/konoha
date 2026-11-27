<script lang="ts">
  import { onMount } from 'svelte';

  let {
    nightMode = false,
    reducedMotion = false
  }: {
    nightMode?: boolean;
    reducedMotion?: boolean;
  } = $props();

  let canvasEl = $state<HTMLCanvasElement | null>(null);

  interface Petal {
    x: number;
    y: number;
    vx: number;
    vy: number;
    size: number;
    rot: number;
    vRot: number;
    flutterPhase: number;
    color: string;
    alpha: number;
    kind: 'petal' | 'firefly';
  }

  const PETAL_COLORS = ['#fbcfe8', '#f9a8d4', '#f472b6', '#fce7f3'];

  function createParticles(w: number, h: number): Petal[] {
    const out: Petal[] = [];
    const petalCount = 34;
    const fireflyCount = 18;
    for (let i = 0; i < petalCount; i += 1) {
      out.push({
        x: ((i * 137) % Math.max(1, w)),
        y: ((i * 89) % Math.max(1, h)),
        vx: 14 + (i % 5) * 4.5,
        vy: 16 + (i % 4) * 5.2,
        size: 3.4 + (i % 3) * 1.3,
        rot: (i * 0.7) % (Math.PI * 2),
        vRot: ((i % 2 === 0 ? 1 : -1) * (0.9 + (i % 4) * 0.35)),
        flutterPhase: i * 0.8,
        color: PETAL_COLORS[i % PETAL_COLORS.length],
        alpha: 0.42 + (i % 4) * 0.12,
        kind: 'petal'
      });
    }
    for (let i = 0; i < fireflyCount; i += 1) {
      out.push({
        x: ((i * 193 + 40) % Math.max(1, w)),
        y: ((i * 113 + 60) % Math.max(1, h)),
        vx: ((i % 2 === 0 ? 1 : -1) * (4 + (i % 3) * 2.5)),
        vy: -5 - (i % 3) * 2.5,
        size: 2.0 + (i % 3) * 0.8,
        rot: 0,
        vRot: 0,
        flutterPhase: i * 1.3,
        color: '#fde68a',
        alpha: 0.35 + (i % 3) * 0.16,
        kind: 'firefly'
      });
    }
    return out;
  }

  onMount(() => {
    const canvas = canvasEl;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = Math.max(320, canvas.clientWidth || 1280);
    let height = Math.max(240, canvas.clientHeight || 760);
    let dpr = Math.min(1.5, window.devicePixelRatio || 1);
    let particles = createParticles(width, height);
    let rafId = 0;
    let lastTs = performance.now();
    let elapsed = 0;

    function resize() {
      if (!canvas) return;
      width = Math.max(320, canvas.clientWidth || 1280);
      height = Math.max(240, canvas.clientHeight || 760);
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      particles = createParticles(width, height);
    }

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
    ro?.observe(canvas);

    function drawFrame(now: number) {
      if (!ctx) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      elapsed += dt;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      if (!reducedMotion) {
        for (const p of particles) {
          if (p.kind === 'petal') {
            p.x += (p.vx + Math.sin(elapsed * 1.4 + p.flutterPhase) * 8) * dt;
            p.y += p.vy * dt;
            p.rot += p.vRot * dt;
            if (p.x > width + 24) p.x = -16;
            if (p.y > height + 24) p.y = -16;

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            const scaleY = 0.55 + 0.45 * Math.sin(elapsed * 3.1 + p.flutterPhase);
            ctx.scale(1, scaleY);
            ctx.globalAlpha = nightMode ? p.alpha * 0.85 : p.alpha * 0.72;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else {
            p.x += (p.vx + Math.cos(elapsed * 1.1 + p.flutterPhase) * 6) * dt;
            p.y += (p.vy + Math.sin(elapsed * 1.6 + p.flutterPhase) * 5) * dt;
            if (p.x < -10) p.x = width + 10;
            if (p.x > width + 10) p.x = -10;
            if (p.y < -10) p.y = height + 10;

            const pulse = 0.45 + 0.55 * Math.sin(elapsed * 2.8 + p.flutterPhase);
            ctx.save();
            ctx.globalAlpha = (nightMode ? p.alpha : p.alpha * 0.45) * pulse;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
        rafId = requestAnimationFrame(drawFrame);
      }
    }

    if (!reducedMotion) {
      rafId = requestAnimationFrame(drawFrame);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  });
</script>

<canvas
  bind:this={canvasEl}
  data-testid="village-petal-canvas"
  class="pointer-events-none absolute inset-0 w-full h-full z-10"
  aria-hidden="true"
></canvas>
