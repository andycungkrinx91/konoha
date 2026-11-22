/**
 * Cinematic 2D Canvas fire-sparkling & rising ember particle engine for the
 * shared Konoha Web UI background (Login, Dashboard, and Console routes).
 * Pure TypeScript + Canvas2D (zero runtime dependencies, GPU-composited).
 */

export interface EmberPalette {
  additive: boolean;
  cores: readonly string[];
  glows: readonly string[];
  groundGlow: string;
  sparkTrailAlpha: number;
  bokehAlpha: number;
}

export interface EmberParticle {
  kind: 'ground' | 'rising' | 'bokeh';
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
  phase: number;
  freq: number;
  colorIdx: number;
}

export interface EmberEngineHandle {
  setMode: (dark: boolean) => void;
  setReducedMotion: (reduced: boolean) => void;
  setIntensity: (level: number) => void;
  resize: () => void;
  dispose: () => void;
}

const DARK_PALETTE: EmberPalette = {
  additive: true,
  cores: ['#fff6cc', '#ffd166', '#ff9e2c', '#ff5400'],
  glows: [
    'rgba(255, 224, 130, 0.92)',
    'rgba(255, 148, 36, 0.88)',
    'rgba(255, 78, 16, 0.82)',
    'rgba(220, 38, 38, 0.72)'
  ],
  groundGlow: 'rgba(255, 92, 22, 0.24)',
  sparkTrailAlpha: 0.92,
  bokehAlpha: 0.24
};

const LIGHT_PALETTE: EmberPalette = {
  additive: false,
  cores: ['#fff0b3', '#ff9e2c', '#ea580c', '#dc2626'],
  glows: [
    'rgba(249, 115, 22, 0.62)',
    'rgba(234, 88, 12, 0.56)',
    'rgba(220, 38, 38, 0.48)',
    'rgba(180, 83, 9, 0.44)'
  ],
  groundGlow: 'rgba(234, 88, 12, 0.14)',
  sparkTrailAlpha: 0.78,
  bokehAlpha: 0.16
};

export function classifyEmberPalette(isDark: boolean): EmberPalette {
  return isDark ? DARK_PALETTE : LIGHT_PALETTE;
}

interface SpawnProfile {
  vxBias: number;
  vxSpread: number;
  vyBase: number;
  vySpread: number;
  radiusMin: number;
  radiusSpread: number;
  seedLifeMax: number;
  maxLifeMin: number;
  maxLifeSpread: number;
  freqMin: number;
  freqSpread: number;
  colorOffset: number;
  colorSpan: number;
}

const SPAWN_PROFILES: Record<EmberParticle['kind'], SpawnProfile> = {
  ground: {
    vxBias: 0.46,
    vxSpread: 58,
    vyBase: 48,
    vySpread: 115,
    radiusMin: 1.0,
    radiusSpread: 2.1,
    seedLifeMax: 1.4,
    maxLifeMin: 0.9,
    maxLifeSpread: 1.4,
    freqMin: 2.5,
    freqSpread: 4.5,
    colorOffset: 0,
    colorSpan: 4
  },
  bokeh: {
    vxBias: 0.5,
    vxSpread: 16,
    vyBase: 16,
    vySpread: 28,
    radiusMin: 10,
    radiusSpread: 18,
    seedLifeMax: 5.0,
    maxLifeMin: 4.8,
    maxLifeSpread: 4.0,
    freqMin: 0.7,
    freqSpread: 0.9,
    colorOffset: 1,
    colorSpan: 3
  },
  rising: {
    vxBias: 0.48,
    vxSpread: 24,
    vyBase: 28,
    vySpread: 64,
    radiusMin: 1.2,
    radiusSpread: 2.6,
    seedLifeMax: 3.5,
    maxLifeMin: 2.4,
    maxLifeSpread: 3.2,
    freqMin: 1.4,
    freqSpread: 2.4,
    colorOffset: 0,
    colorSpan: 4
  }
};

function resolveSpawnY(
  kind: EmberParticle['kind'],
  safeH: number,
  seedVertical: boolean
): number {
  if (kind === 'ground') {
    const groundBandTop = safeH * 0.84;
    return seedVertical
      ? groundBandTop + Math.random() * (safeH - groundBandTop + 12)
      : safeH - Math.random() * (safeH * 0.08) + 8;
  }
  if (seedVertical) return Math.random() * safeH;
  return kind === 'bokeh'
    ? safeH + 24 + Math.random() * 60
    : safeH - Math.random() * (safeH * 0.14) + 12;
}

export function spawnEmberParticle(
  kind: EmberParticle['kind'],
  width: number,
  height: number,
  seedVertical = false
): EmberParticle {
  const safeW = Math.max(1, Number.isFinite(width) ? width : 1280);
  const safeH = Math.max(1, Number.isFinite(height) ? height : 720);
  const spec = SPAWN_PROFILES[kind];

  return {
    kind,
    x: Math.random() * safeW,
    y: resolveSpawnY(kind, safeH, seedVertical),
    vx: (Math.random() - spec.vxBias) * spec.vxSpread,
    vy: -(spec.vyBase + Math.random() * spec.vySpread),
    radius: spec.radiusMin + Math.random() * spec.radiusSpread,
    life: seedVertical ? Math.random() * spec.seedLifeMax : 0,
    maxLife: spec.maxLifeMin + Math.random() * spec.maxLifeSpread,
    phase: Math.random() * Math.PI * 2,
    freq: spec.freqMin + Math.random() * spec.freqSpread,
    colorIdx: spec.colorOffset + Math.floor(Math.random() * spec.colorSpan)
  };
}

export function stepEmberParticle(
  p: EmberParticle,
  dt: number,
  width: number,
  height: number
): boolean {
  if (!Number.isFinite(dt) || dt <= 0 || width <= 0 || height <= 0) {
    return false;
  }
  p.life += dt;
  const swirl = Math.sin(p.life * p.freq + p.phase) * (p.kind === 'ground' ? 32 : 18);
  p.x += (p.vx + swirl) * dt;
  p.y += p.vy * dt;

  // Ground sparks accelerate subtly upward with thermal updraft
  if (p.kind === 'ground') {
    p.vy -= 14 * dt;
  }

  const outOfBounds = p.y < -48 || p.x < -64 || p.x > width + 64 || p.life >= p.maxLife;
  if (outOfBounds) {
    const fresh = spawnEmberParticle(p.kind, width, height, false);
    Object.assign(p, fresh);
  }
  return true;
}

export function createEmberFieldEngine(
  canvas: HTMLCanvasElement,
  initialOpts: { isDark?: boolean; reducedMotion?: boolean; intensity?: number } = {}
): EmberEngineHandle {
  const ctx = canvas.getContext('2d');
  let isDark = initialOpts.isDark ?? true;
  let reducedMotion = initialOpts.reducedMotion ?? false;
  let intensity = initialOpts.intensity ?? 1;
  let disposed = false;
  let rafId = 0;
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let lastTs = typeof performance !== 'undefined' ? performance.now() : 0;

  const particles: EmberParticle[] = [];

  function initPool() {
    particles.length = 0;
    for (let i = 0; i < 42; i++) particles.push(spawnEmberParticle('ground', width, height, true));
    for (let i = 0; i < 40; i++) particles.push(spawnEmberParticle('rising', width, height, true));
    for (let i = 0; i < 8; i++) particles.push(spawnEmberParticle('bokeh', width, height, true));
  }

  function resize() {
    if (disposed || typeof window === 'undefined') return;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = Math.max(1, canvas.clientWidth || window.innerWidth || 1280);
    height = Math.max(1, canvas.clientHeight || window.innerHeight || 720);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (particles.length === 0) initPool();
  }

  function drawFrame() {
    if (!ctx || disposed) return;
    const pal = classifyEmberPalette(isDark);
    ctx.clearRect(0, 0, width, height);

    // Subtle ground fire reflection along bottom horizon
    const groundGrad = ctx.createLinearGradient(0, height * 0.72, 0, height);
    groundGrad.addColorStop(0, 'rgba(0,0,0,0)');
    groundGrad.addColorStop(1, pal.groundGlow);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = intensity;
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, height * 0.72, width, height * 0.28);

    ctx.globalCompositeOperation = pal.additive ? 'lighter' : 'source-over';

    for (const p of particles) {
      const progress = p.life / Math.max(0.01, p.maxLife);
      const fadeIn = Math.min(1, progress * 5.0);
      const fadeOut = Math.max(0, 1 - Math.pow(progress, 1.8));
      const twinkle = 0.65 + 0.35 * Math.sin(p.life * p.freq * 2.1 + p.phase);
      const alpha = fadeIn * fadeOut * twinkle * intensity;
      if (alpha <= 0.02) continue;

      if (p.kind === 'bokeh') {
        const rg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.radius);
        rg.addColorStop(0, pal.glows[p.colorIdx]);
        rg.addColorStop(1, 'rgba(255, 100, 0, 0)');
        ctx.globalAlpha = alpha * pal.bokehAlpha;
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      // Draw spark streak tail + bright glowing core
      const tailLen = p.kind === 'ground' ? 0.048 : 0.032;
      ctx.globalAlpha = alpha * pal.sparkTrailAlpha;
      ctx.strokeStyle = pal.glows[p.colorIdx];
      ctx.lineWidth = p.radius * 1.15;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.x - p.vx * tailLen, p.y - p.vy * tailLen);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      ctx.globalAlpha = alpha;
      ctx.fillStyle = pal.cores[p.colorIdx];
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius * 0.85, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function tick(now: number) {
    if (disposed || reducedMotion) return;
    rafId = requestAnimationFrame(tick);
    if (typeof document !== 'undefined' && document.hidden) {
      lastTs = now;
      return;
    }
    const dt = Math.min((now - lastTs) / 1000, 0.05);
    lastTs = now;
    for (const p of particles) {
      stepEmberParticle(p, dt, width, height);
    }
    drawFrame();
  }

  function startOrDrawStatic() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    drawFrame();
    if (!reducedMotion && !disposed && typeof requestAnimationFrame !== 'undefined') {
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  const onVisibility = () => {
    if (!document.hidden) lastTs = performance.now();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  resize();
  startOrDrawStatic();

  return {
    setMode(dark: boolean) {
      isDark = dark;
      if (reducedMotion) drawFrame();
    },
    setReducedMotion(reduced: boolean) {
      if (reducedMotion === reduced) return;
      reducedMotion = reduced;
      startOrDrawStatic();
    },
    setIntensity(level: number) {
      intensity = Math.max(0.1, Math.min(1.2, level));
      if (reducedMotion) drawFrame();
    },
    resize,
    dispose() {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    }
  };
}
